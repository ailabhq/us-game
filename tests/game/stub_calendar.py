"""A stub OpenTimestamps calendar for tests and for a live lane's Worker.

POST <prefix>/digest answers a timestamp that appends a per-prefix salt and ends in a pending
attestation naming <origin><prefix>. GET <prefix>/timestamp/<commitment> answers 404 until the
calendar is confirmed, then a timestamp that ends in a Bitcoin attestation.

As a script, from the repo root, `python3 -m tests.game.stub_calendar --port 9511 --confirm-file /path/to/flag` serves
the prefixes /a and /b, so a Worker with OTS_CALENDARS=http://127.0.0.1:9511/a,http://127.0.0.1:9511/b
gets two replies whose leading operations differ. Creating the flag file confirms every commitment.
"""

from __future__ import annotations

import argparse
import hashlib
import threading
from collections.abc import Callable
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from game import proofs

HEIGHT = 800_000


def salt(prefix: str) -> bytes:
    return hashlib.sha256(prefix.encode()).digest()[:8]


class Calendar:
    def __init__(self, confirmed: Callable[[], bool] = lambda: False, port: int = 0) -> None:
        self.confirmed = confirmed
        self.requests: list[tuple[str, str]] = []
        calendar = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args) -> None:
                pass

            def _send(self, status: int, body: bytes) -> None:
                self.send_response(status)
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def do_POST(self) -> None:
                prefix = self.path.removesuffix("/digest")
                self.rfile.read(int(self.headers.get("Content-Length", 0)))
                calendar.requests.append(("POST", self.path))
                if not self.path.endswith("/digest"):
                    return self._send(404, b"")
                uri = f"{calendar.origin}{prefix}"
                step = proofs.Step(0xF0, salt(prefix), (proofs.pending(uri),))
                self._send(200, proofs.timestamp_bytes((step,)))

            def do_GET(self) -> None:
                calendar.requests.append(("GET", self.path))
                prefix, _, commitment = self.path.rpartition("/timestamp/")
                if not commitment or not calendar.confirmed():
                    return self._send(404, b"Not found")
                step = proofs.Step(0xF0, b"\x99", (proofs.Step(0x08, b"", (proofs.bitcoin(HEIGHT),)),))
                self._send(200, proofs.timestamp_bytes((step,)))

        self.server = ThreadingHTTPServer(("127.0.0.1", port), Handler)
        self.origin = f"http://127.0.0.1:{self.server.server_port}"
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)

    def __enter__(self) -> Calendar:
        self.thread.start()
        return self

    def __exit__(self, *exc) -> None:
        self.server.shutdown()
        self.server.server_close()


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, required=True)
    parser.add_argument("--confirm-file", type=Path, required=True)
    args = parser.parse_args()
    with Calendar(args.confirm_file.exists, args.port) as calendar:
        print(f"stub calendar on {calendar.origin}", flush=True)
        calendar.thread.join()


if __name__ == "__main__":
    main()
