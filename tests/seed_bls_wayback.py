"""Seed a BLS source's raw folder with byte-exact Wayback Machine copies of the pages a run reads.

BLS answered 403 to the operator's host on 2026-11-27 (Akamai "Access Denied", error id
0.c66bd117.1795800686.a9a1c6f), so a live run there cannot reach www.bls.gov or download.bls.gov.
This script runs a source step with a getter that reads each BLS URL from its Wayback `id_` copy,
which replays the bytes BLS served at capture time. It saves each page under the BLS URL with the
capture time as its fetch time, and adds the capture URL to the page's .meta.json, so anyone can
refetch it and match the sha256. When the crawler took the page gzip-encoded, the copy is saved
decompressed, as BLS serves it to a client that asks for no encoding. Then
`python3 -m game <step> <source> --offline --raw data/raw/game` runs from the saved pages. A page
already saved is read back, never downloaded again.

    python3 tests/seed_bls_wayback.py <backfill|fetch|schedule> <source> [--now ISO] [--raw DIR]
"""

from __future__ import annotations

import argparse
import gzip
import json
import re
import sys
import time
import urllib.error
import urllib.request
from datetime import UTC, datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from game import raw  # noqa: E402
from game.__main__ import _instant  # noqa: E402
from game.sources import SOURCES  # noqa: E402

WAYBACK = "https://web.archive.org/web/{}id_/{}"
CDX = "https://web.archive.org/cdx/search/cdx?url={}&filter=statuscode:200&fl=timestamp,original,length"
PAUSE_SECONDS = 6.0
THROTTLED_WAITS = (60, 180, 600, 1200)
TIMEOUT_SECONDS = 90
STEPS = {"backfill": "backfill", "fetch": "fetch_latest", "schedule": "schedule"}


class Unusable(Exception):
    pass


class Wayback:
    def __init__(self, save_to: Path) -> None:
        self.save_to = save_to
        self.saved = raw.offline(save_to)
        self.requests = 0

    def __call__(self, url: str) -> raw.Raw:
        try:
            return self.saved(url)
        except FileNotFoundError:
            pass
        hint = _hint(url)
        try:
            final, body = self._capture(WAYBACK.format(hint, url))
        except (urllib.error.HTTPError, Unusable) as exc:
            print(f"{url}: {exc}; trying the other captures, longest first", file=sys.stderr)
            captures = [line.split() for line in self._get(CDX.format(url))[1].decode().splitlines()]
            longest = sorted(captures, key=lambda c: (-int(c[2]) if c[2].isdigit() else 0, abs(int(c[0][:8]) - int(hint[:8]))))
            for stamp, original, _ in longest:
                try:
                    final, body = self._capture(WAYBACK.format(stamp, original))
                    break
                except Unusable as exc:
                    print(f"{url}: {exc}", file=sys.stderr)
            else:
                raise FileNotFoundError(f"the Wayback Machine holds no whole 200 copy of {url}") from None
        stamp = re.search(r"/web/(\d{14})id_/", final)
        page = raw.Raw(url, body, datetime.strptime(stamp[1], "%Y%m%d%H%M%S").replace(tzinfo=UTC))
        raw.save(self.save_to, page)
        meta = self.save_to / f"{raw.file_name(url)}.meta.json"
        meta.write_text(json.dumps({**json.loads(meta.read_text(encoding="utf-8")), "wayback": final}) + "\n",
                        encoding="utf-8")
        return page

    def _capture(self, url: str) -> tuple[str, bytes]:
        final, body, whole = self._get(url)
        if not re.search(r"/web/\d{14}id_/", final):
            raise Unusable(f"the Wayback Machine answered {final}, not a capture")
        if not whole or (final.endswith(".htm") and b"</html>" not in body[-2048:].lower()):
            raise Unusable(f"the copy at {final} is shorter than the page BLS served")
        if b"<title>Access Denied</title>" in body:
            raise Unusable(f"the copy at {final} is BLS's Access Denied page")
        return final, body

    def _get(self, url: str) -> tuple[str, bytes, bool]:
        """The final URL, the decoded body, and whether the body is as long as the one the crawler
        saw. The Wayback Machine refuses connections or answers 429 for minutes after a burst, so a
        throttled request waits and tries again."""
        for wait in (*THROTTLED_WAITS, None):
            if self.requests:
                time.sleep(PAUSE_SECONDS)
            self.requests += 1
            started = time.monotonic()
            request = urllib.request.Request(url, headers={"User-Agent": raw.user_agent()})
            try:
                with urllib.request.urlopen(request, timeout=TIMEOUT_SECONDS) as response:
                    body = response.read()
                    final = response.geturl()
                    encoding = response.headers.get("Content-Encoding")
                    length = response.headers.get("x-archive-orig-content-length")
                    cut = "truncated" in (response.headers.get("Warning") or "")
            except (urllib.error.URLError, ConnectionError, TimeoutError) as exc:
                throttled = getattr(exc, "code", None) in (429, 503) or not isinstance(exc, urllib.error.HTTPError)
                if wait is None or not throttled:
                    raise
                print(f"GET {url}: {exc}; waiting {wait} s", file=sys.stderr)
                time.sleep(wait)
                continue
            whole = not cut and (length is None or int(length) == len(body))
            if encoding == "gzip":
                try:
                    body = gzip.decompress(body)
                except EOFError:
                    whole = False
            elif encoding not in (None, "identity"):
                raise ValueError(f"{final}: cannot decode Content-Encoding {encoding}")
            print(f"GET {final}: {len(body)} bytes in {time.monotonic() - started:.2f} s", file=sys.stderr)
            return final, body, whole
        raise AssertionError("unreachable")


def _hint(url: str) -> str:
    """The capture time to ask for: an archived release's own date, else the newest capture."""
    m = re.search(r"_(\d{2})(\d{2})(\d{4})\.htm$", url)
    return f"{m[3]}{m[1]}{m[2]}" if m else "21000101"


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("step", choices=sorted(STEPS))
    parser.add_argument("source")
    parser.add_argument("--now", type=_instant, default=datetime.now(UTC))
    parser.add_argument("--raw", type=Path, default=ROOT / "data" / "raw" / "game")
    args = parser.parse_args()
    get = Wayback(args.raw / args.source)
    result = getattr(SOURCES[args.source], STEPS[args.step])(args.now, get)
    print(f"{args.source} {args.step}: {len(result)} items from {get.requests} Wayback requests")
    return 0


if __name__ == "__main__":
    sys.exit(main())
