#!/usr/bin/env python3
"""clockproxy.py <lane> --port P: a reverse proxy in front of the lane's Worker that adds the lane's pinned
X-Dev-Now to every request and passes everything else through unchanged (status, headers, body, no redirect
following). It lets a client that cannot set headers, such as a fresh agent tester's own curl, play the pinned
Turn after the real Lock has passed. Prints `clockproxy ready on <port>`.
"""
import argparse
import datetime
import http.client
import os
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse

ap = argparse.ArgumentParser()
ap.add_argument("lane")
ap.add_argument("--port", type=int, required=True)
a = ap.parse_args()
env = {}
for line in open(os.path.join(os.environ.get("VUG_ROOT", "/tmp/verify-us-game"), a.lane, "lane.env")):
    k, _, v = line.strip().partition("=")
    if k:
        env[k] = v
up = urlparse(env["BASE"])
assert up.hostname == "127.0.0.1", f"refusing: {env['BASE']} is not loopback"
pin = datetime.datetime.fromisoformat(env["PIN"].replace("Z", "+00:00"))
t0 = float(env["T0"])
HOP = {"connection", "keep-alive", "transfer-encoding", "te", "trailer", "upgrade", "proxy-connection", "host"}


def dev_now():
    t = pin + datetime.timedelta(seconds=time.time() - t0)
    return t.isoformat(timespec="milliseconds").replace("+00:00", "Z")


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *_):
        pass

    def forward(self):
        n = int(self.headers.get("Content-Length") or 0)
        body = self.rfile.read(n) if n else None
        headers = {k: v for k, v in self.headers.items() if k.lower() not in HOP}
        headers["X-Dev-Now"] = dev_now()
        c = http.client.HTTPConnection(up.hostname, up.port, timeout=60)
        c.request(self.command, self.path, body=body, headers=headers)
        r = c.getresponse()
        data = r.read()
        self.send_response(r.status, r.reason)
        for k, v in r.getheaders():
            if k.lower() not in HOP and k.lower() != "content-length":
                self.send_header(k, v)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(data)
        c.close()

    do_GET = do_POST = do_PUT = do_DELETE = do_HEAD = do_PATCH = do_OPTIONS = forward


srv = ThreadingHTTPServer(("127.0.0.1", a.port), Handler)
print(f"clockproxy ready on {a.port}", flush=True)
srv.serve_forever()
