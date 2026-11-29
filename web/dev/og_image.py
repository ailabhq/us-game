#!/usr/bin/env python3
"""Render web/og-image.png, the picture that link previews of the site show.

It runs the app's own share renderer (web/js/app/share.js) in headless Chromium: Share, then Download image,
with the frame cut to 1600x840 and scaled to 1200x630, the 1.91:1 social-card size the meta tags declare. The
page is served from web/ on this machine but opened as https://HOST/, so the caption prints HOST, the way it
does on the live site.

    python3 web/dev/og_image.py [--host game.ailab.to] [--out web/og-image.png]

Needs `pip install playwright` and `playwright install chromium`. Run it after a change to the map, the banners
or the caption, and commit the PNG.
"""

import argparse
import base64
import functools
import http.server
import re
import threading
import urllib.request
from pathlib import Path

from playwright.sync_api import sync_playwright

WEB = Path(__file__).resolve().parents[1]
SHARE_W, SHARE_H = 1600, 840  # the share frame: 1600 wide, as share.js draws, and 840 tall, which scales to 630
OUT_W, OUT_H = 1200, 630


class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


def serve():
    handler = functools.partial(Quiet, directory=str(WEB))
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server


def render(host, out):
    server = serve()
    local = f"http://127.0.0.1:{server.server_address[1]}"
    with sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page(viewport={"width": SHARE_W, "height": 900}, accept_downloads=True)

        def route(r):
            url = r.request.url
            path = url.split(host, 1)[1]
            if path.startswith("/js/app/share.js"):
                body = urllib.request.urlopen(local + path).read().decode()
                body, n = re.subn(r"height = IMG_H", f"height = {SHARE_H}", body)
                assert n == 1, "share.js no longer takes its frame height as `height = IMG_H`"
                r.fulfill(status=200, content_type="text/javascript", body=body)
            elif path.startswith("/api/") or path.startswith("/auth/"):
                r.fulfill(status=404, body="")
            else:
                r.fulfill(response=r.fetch(url=local + path))

        page.route(re.compile(rf"^https://{re.escape(host)}/"), route)
        page.goto(f"https://{host}/")
        page.wait_for_load_state("networkidle")
        page.wait_for_timeout(3000)
        page.click("#btn-share")
        with page.expect_download() as download:
            page.click('#share-pop [data-act="image"]')
        shot = Path(download.value.path()).read_bytes()
        data = page.evaluate(
            """async ([b64, w, h]) => {
                const img = new Image();
                img.src = "data:image/png;base64," + b64;
                await img.decode();
                const c = document.createElement("canvas");
                c.width = w; c.height = h;
                const ctx = c.getContext("2d");
                ctx.imageSmoothingQuality = "high";
                ctx.drawImage(img, 0, 0, w, h);
                return c.toDataURL("image/png").split(",")[1];
            }""",
            [base64.b64encode(shot).decode(), OUT_W, OUT_H],
        )
        Path(out).write_bytes(base64.b64decode(data))
        browser.close()
    server.shutdown()


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--host", default="game.ailab.to")
    ap.add_argument("--out", default=str(WEB / "og-image.png"))
    args = ap.parse_args()
    render(args.host, args.out)
    print(f"wrote {args.out}")
