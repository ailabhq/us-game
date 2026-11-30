"""hbserver: one recorded Chromium for one verification run, driven over HTTP by the `hb` client.

Writes OUT/events.jsonl, OUT/shots/NNN.png and OUT/video/*.webm; `shutdown` closes the context (finalizing
the video) and writes OUT/videos.json. Prints `hbserver ready on <port>` once it takes commands.

github.com resolves to a local HTTPS stub on port+1000 (--host-resolver-rules) that renders a consent page.
Authorize goes to the Worker's /auth/dev with the return target taken from the OAuth `state`, so everything
after the consent page is the Worker's own signIn(). Cancel goes to the real /auth/github/callback?error=access_denied.

Clock pin: the page clock starts at --pin + (now - --t0) and ticks in real time; every /api/, /auth/, /t/ and /r/
request to --base carries X-Dev-Now with the same ticking instant (the Worker honours it only with DEV_CLOCK=1).

Read-only observation: every string the page draws on a 1600x900 canvas (a share card) is kept per canvas, and
`card-text` prints the last card's. Nothing in the page reads it, so the app behaves as it does without it.
"""
import argparse
import datetime
import json
import re
import ssl
import sys
import threading
import time
import urllib.parse
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

from playwright.sync_api import sync_playwright

ap = argparse.ArgumentParser()
ap.add_argument("--port", type=int, required=True)
ap.add_argument("--out", required=True)
ap.add_argument("--base", required=True)
ap.add_argument("--label", required=True)
ap.add_argument("--gh-id", required=True)
ap.add_argument("--gh-login", required=True)
ap.add_argument("--gh-name", default="")
ap.add_argument("--gh-created", default="2016-03-01T00:00:00Z", help="GitHub account creation time the consent page signs in with")
ap.add_argument("--cert-dir", required=True, help="folder holding gh.crt and gh.key for the github.com stub")
ap.add_argument("--pin", required=True, help="ISO instant the clocks start from, e.g. 2026-11-27T21:00:00Z")
ap.add_argument("--t0", type=float, required=True, help="epoch seconds at which the pinned clock read --pin")
ap.add_argument("--start-url", default="about:blank")
args = ap.parse_args()

if not re.match(r"^http://(127\.0\.0\.1|localhost):\d+$", args.base):
    sys.exit(f"refusing: --base {args.base} is not a loopback origin; this harness never drives production")

PIN_MS = datetime.datetime.fromisoformat(args.pin.replace("Z", "+00:00")).timestamp() * 1000


def dev_now_ms():
    return PIN_MS + (time.time() - args.t0) * 1000


def dev_now_iso():
    return datetime.datetime.fromtimestamp(dev_now_ms() / 1000, datetime.timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


out = Path(args.out)
(out / "shots").mkdir(parents=True, exist_ok=True)
(out / "video").mkdir(parents=True, exist_ok=True)
events = open(out / "events.jsonl", "a")

W, H = 1280, 800

GITHUB_AUTHORIZE = """<!doctype html><html><head><title>Authorize application</title>
<style>body{{font-family:-apple-system,Segoe UI,Helvetica,Arial;background:#f6f8fa;margin:0;color:#1f2328}}
.top{{background:#24292f;color:#fff;padding:14px 32px;font-weight:600}}
.box{{width:460px;margin:48px auto;background:#fff;border:1px solid #d0d7de;border-radius:6px;padding:28px}}
h1{{font-size:22px;font-weight:400;text-align:center}} .row{{border-top:1px solid #d0d7de;padding:14px 0;font-size:14px}}
.btns{{display:flex;gap:12px;margin-top:18px}} button{{flex:1;padding:8px;border-radius:6px;font-size:14px;border:1px solid #d0d7de;cursor:pointer}}
.ok{{background:#1f883d;color:#fff;border-color:#1a7f37}} .muted{{color:#59636e;font-size:12px;text-align:center;margin-top:14px}}</style></head>
<body><div class=top>GitHub</div><div class=box>
<h1>Authorize <b>us-game</b></h1>
<div class=row><b>us-game</b> by <b>ailabhq</b> wants to access your <b>{login}</b> account</div>
<div class=row><b>Personal user data</b><br>Read-only access to your public profile</div>
<div class=btns><button id=cancel>Cancel</button><button class=ok id=ok>Authorize ailabhq</button></div>
<div class=muted>Authorizing will redirect to <b>{origin}</b></div></div>
<script>
const q=new URLSearchParams(location.search);const state=q.get('state')||'';
const target=decodeURIComponent(state.slice(state.indexOf('.')+1))||'/';
document.getElementById('ok').onclick=()=>{{location.href={dev!r}+'&return='+encodeURIComponent(target)}};
document.getElementById('cancel').onclick=()=>{{location.href={cb!r}+'?error=access_denied&state='+encodeURIComponent(state)}};
</script></body></html>"""

GITHUB_OTHER = """<!doctype html><html><head><title>GitHub</title></head><body style="font-family:Helvetica;padding:40px">
<h2>GitHub</h2><p>This page is outside the test. Use the browser's Back to return.</p></body></html>"""

OVERLAY_JS = """([label, caption, cur]) => {
  let cap = document.getElementById('__ut_cap');
  if (!cap) {
    cap = document.createElement('div'); cap.id = '__ut_cap';
    cap.style.cssText = 'position:fixed;left:0;right:0;bottom:0;z-index:2147483647;pointer-events:none;background:rgba(10,10,20,.82);color:#fff;font:15px/1.35 -apple-system,Helvetica,Arial;padding:8px 14px;max-height:5.6em;overflow:hidden';
    document.documentElement.appendChild(cap);
    const tag = document.createElement('div'); tag.id = '__ut_tag';
    tag.style.cssText = 'position:fixed;left:8px;top:8px;z-index:2147483647;pointer-events:none;background:rgba(200,30,60,.9);color:#fff;font:bold 13px Helvetica;padding:3px 8px;border-radius:4px';
    document.documentElement.appendChild(tag);
    const dot = document.createElement('div'); dot.id = '__ut_cur';
    dot.style.cssText = 'position:fixed;width:22px;height:22px;margin:-11px 0 0 -11px;border-radius:50%;border:3px solid #ff2d55;background:rgba(255,45,85,.25);z-index:2147483647;pointer-events:none;display:none';
    document.documentElement.appendChild(dot);
  }
  document.getElementById('__ut_tag').textContent = label;
  cap.textContent = caption;
  const dot = document.getElementById('__ut_cur');
  if (cur) { dot.style.display = 'block'; dot.style.left = cur[0] + 'px'; dot.style.top = cur[1] + 'px'; }
}"""

HIDE_JS = "(v) => { for (const id of ['__ut_cap','__ut_tag','__ut_cur']) { const e = document.getElementById(id); if (e) e.style.visibility = v ? 'hidden' : 'visible'; } }"

CARD_TEXT_JS = """(() => {
  const cards = [];
  Object.defineProperty(window, "__vugCards", { value: cards });
  const fillText = CanvasRenderingContext2D.prototype.fillText;
  CanvasRenderingContext2D.prototype.fillText = function (t, ...a) {
    const c = this.canvas;
    if (c && c.width === 1600 && c.height === 900) {
      let card = cards.find((x) => x.canvas === c);
      if (!card) { card = { canvas: c, text: [] }; cards.push(card); if (cards.length > 20) cards.shift(); }
      card.text.push(String(t));
    }
    return fillText.call(this, t, ...a);
  };
})()"""

SCAN_JS = r"""() => {
  const W = innerWidth, H = innerHeight;
  const sel = 'a[href],button,input,select,textarea,summary,[role=button],[role=link],[role=tab],[role=slider],[role=checkbox],[role=radio],[role=menuitem],[role=option],[tabindex]:not([tabindex="-1"]),[onclick]';
  const items = [];
  const seen = new Set();
  for (const el of document.querySelectorAll(sel)) {
    if (el.closest('#__ut_cap,#__ut_tag,#__ut_cur')) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2 || r.bottom <= 0 || r.right <= 0 || r.top >= H || r.left >= W) continue;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) === 0) continue;
    const x = Math.round((Math.max(0, r.left) + Math.min(W, r.right)) / 2);
    const y = Math.round((Math.max(0, r.top) + Math.min(H, r.bottom)) / 2);
    const hit = document.elementFromPoint(x, y);
    if (!hit || !(hit === el || el.contains(hit) || hit.contains(el))) continue;
    let label = (el.getAttribute('aria-label') || el.innerText || el.getAttribute('placeholder') || el.getAttribute('title') || el.getAttribute('alt') || '').trim().replace(/\s+/g, ' ');
    if (!label && el.tagName === 'INPUT') label = el.labels && el.labels[0] ? el.labels[0].innerText.trim() : '';
    label = label.slice(0, 90);
    const key = x + ',' + y + ',' + label;
    if (seen.has(key)) continue;
    seen.add(key);
    const kind = el.getAttribute('role') || (el.tagName === 'INPUT' ? 'input:' + (el.type || 'text') : el.tagName.toLowerCase());
    const extra = [];
    if (el.disabled || el.getAttribute('aria-disabled') === 'true') extra.push('disabled');
    if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') extra.push('value=' + JSON.stringify(el.type === 'checkbox' ? el.checked : el.value));
    if (el.tagName === 'A' && el.getAttribute('href')) extra.push('link');
    items.push({ kind, label, x, y, extra: extra.join(' ') });
  }
  const lines = [];
  const walker = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_TEXT);
  let n; let last = '';
  while ((n = walker.nextNode())) {
    const t = n.textContent.replace(/\s+/g, ' ').trim();
    if (!t) continue;
    const p = n.parentElement;
    if (!p || p.closest('#__ut_cap,#__ut_tag,#__ut_cur,script,style,noscript')) continue;
    const range = document.createRange(); range.selectNodeContents(n);
    const r = range.getBoundingClientRect();
    if (r.width < 1 || r.height < 1 || r.bottom <= 0 || r.right <= 0 || r.top >= H || r.left >= W) continue;
    const cs = getComputedStyle(p);
    if (cs.visibility === 'hidden' || Number(cs.opacity) === 0) continue;
    if (t !== last) lines.push(t);
    last = t;
  }
  return { items, text: lines.join('\n').slice(0, 3500), title: document.title };
}"""

origin = args.base
dev_url = (
    f"{origin}/auth/dev?github_id={args.gh_id}&created_at={urllib.parse.quote(args.gh_created)}"
    + (f"&name={urllib.parse.quote(args.gh_name)}" if args.gh_name else "")
)
gh_port = args.port + 1000


class GithubHandler(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def do_GET(self):
        if self.path.startswith("/login/oauth/authorize"):
            body = GITHUB_AUTHORIZE.format(login=args.gh_login, origin=origin, dev=dev_url, cb=f"{origin}/auth/github/callback")
        else:
            body = GITHUB_OTHER
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.end_headers()
        self.wfile.write(body.encode())


gh_server = HTTPServer(("127.0.0.1", gh_port), GithubHandler)
tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
tls.load_cert_chain(Path(args.cert_dir) / "gh.crt", Path(args.cert_dir) / "gh.key")
gh_server.socket = tls.wrap_socket(gh_server.socket, server_side=True)
threading.Thread(target=gh_server.serve_forever, daemon=True).start()

pw = sync_playwright().start()
browser = pw.chromium.launch(headless=True, args=[f"--host-resolver-rules=MAP github.com 127.0.0.1:{gh_port}"])
context = browser.new_context(
    viewport={"width": W, "height": H},
    record_video_dir=str(out / "video"),
    record_video_size={"width": W, "height": H},
    permissions=["clipboard-read", "clipboard-write"],
    ignore_https_errors=True,
)
context.clock.install(time=datetime.datetime.fromtimestamp(dev_now_ms() / 1000, datetime.timezone.utc))
context.add_init_script(CARD_TEXT_JS)


def pin_worker_clock(route):
    route.continue_(headers={**route.request.headers, "x-dev-now": dev_now_iso()})


context.route(re.compile("^" + re.escape(origin) + r"/(api|auth|t|r)/"), pin_worker_clock)

page = context.new_page()
t0 = time.time()
state = {"caption": "", "cur": None, "shot": 0, "items": [], "pages": [page], "all_pages": [page]}


def watch(p):
    p.on("pageerror", lambda e: log("pageerror", url=p.url, error=str(e)))
    p.on("console", lambda m: m.type == "error" and log("console_error", url=p.url, text=m.text))
    p.on("response", lambda r: r.status >= 400 and log("http_error", url=r.url, status=r.status))


def on_page(p):
    state["pages"].append(p)
    state["all_pages"].append(p)
    watch(p)


context.on("page", on_page)
watch(page)


def active():
    pages = [p for p in state["pages"] if not p.is_closed()]
    state["pages"] = pages
    return pages[-1]


def log(kind, **kw):
    events.write(json.dumps({"t": round(time.time() - t0, 2), "kind": kind, **kw}) + "\n")
    events.flush()


def overlay():
    p = active()
    try:
        p.evaluate(OVERLAY_JS, [args.label, state["caption"], state["cur"]])
    except Exception:
        pass


def settle():
    p = active()
    try:
        p.wait_for_load_state("domcontentloaded", timeout=8000)
    except Exception:
        pass
    p.wait_for_timeout(900)
    overlay()


def look():
    p = active()
    settle()
    state["shot"] += 1
    shot = out / "shots" / f"{state['shot']:03d}.png"
    try:
        p.evaluate(HIDE_JS, True)
    except Exception:
        pass
    p.screenshot(path=str(shot))
    try:
        p.evaluate(HIDE_JS, False)
    except Exception:
        pass
    try:
        scan = p.evaluate(SCAN_JS)
    except Exception as e:
        scan = {"items": [], "text": f"(page not readable: {e})", "title": ""}
    state["items"] = scan["items"]
    lines = [f"URL: {p.url}", f"Title: {scan['title']}", f"Screenshot: {shot} (1280x800; screenshot pixels equal click coordinates; open it with your read tool to see the page)"]
    if len([x for x in state["pages"] if not x.is_closed()]) > 1:
        lines.append("Note: a new browser tab opened; you are now looking at it. `hb closetab` closes it and returns to the previous tab.")
    lines.append("Interactive elements in view (number, kind, label, centre x,y):")
    for i, it in enumerate(scan["items"], 1):
        lines.append(f"  [{i}] {it['kind']} \"{it['label']}\" at ({it['x']},{it['y']}) {it['extra']}".rstrip())
    lines.append("Visible text:")
    lines.append(scan["text"])
    log("look", url=p.url, shot=str(shot))
    return "\n".join(lines)


def point(a):
    if len(a) == 1:
        i = int(a[0])
        if not 1 <= i <= len(state["items"]):
            raise ValueError(f"no element [{i}] in the last look")
        it = state["items"][i - 1]
        return it["x"], it["y"], it["label"]
    return int(float(a[0])), int(float(a[1])), ""


def do(cmd, a):
    p = active()
    if cmd == "look":
        return look()
    if cmd == "say":
        text = " ".join(a)
        state["caption"] = text
        log("say", text=text)
        overlay()
        return "noted"
    if cmd == "wait":
        secs = min(float(a[0]) if a else 2, 20)
        p.wait_for_timeout(secs * 1000)
        log("wait", secs=secs)
        return look()
    if cmd in ("click", "dblclick", "hover"):
        x, y, label = point(a)
        state["cur"] = [x, y]
        overlay()
        p.mouse.move(x, y, steps=8)
        if cmd == "click":
            p.mouse.click(x, y)
        elif cmd == "dblclick":
            p.mouse.dblclick(x, y)
        log(cmd, x=x, y=y, label=label)
        return look()
    if cmd == "drag":
        x1, y1, x2, y2 = (int(float(v)) for v in a[:4])
        state["cur"] = [x1, y1]
        overlay()
        p.mouse.move(x1, y1, steps=6)
        p.mouse.down()
        p.mouse.move(x2, y2, steps=20)
        p.mouse.up()
        state["cur"] = [x2, y2]
        log("drag", x1=x1, y1=y1, x2=x2, y2=y2)
        return look()
    if cmd == "fill":
        x, y, label = point(a[:1])
        text = " ".join(a[1:])
        state["cur"] = [x, y]
        overlay()
        p.mouse.click(x, y)
        p.keyboard.press("ControlOrMeta+a")
        p.keyboard.press("Backspace")
        p.keyboard.type(text, delay=40)
        log("fill", x=x, y=y, label=label, text=text)
        return look()
    if cmd == "type":
        text = " ".join(a)
        p.keyboard.type(text, delay=40)
        log("type", text=text)
        return look()
    if cmd == "key":
        p.keyboard.press(a[0])
        log("key", key=a[0])
        return look()
    if cmd == "scroll":
        direction = a[0] if a else "down"
        amount = int(a[1]) if len(a) > 1 else 500
        if len(a) > 3:
            p.mouse.move(int(a[2]), int(a[3]))
        dx, dy = {"down": (0, amount), "up": (0, -amount), "right": (amount, 0), "left": (-amount, 0)}[direction]
        p.mouse.wheel(dx, dy)
        log("scroll", direction=direction, amount=amount)
        return look()
    if cmd == "goto":
        url = a[0]
        if url.startswith("/"):
            url = origin + url
        p.goto(url)
        log("goto", url=url)
        return look()
    if cmd == "back":
        p.go_back()
        log("back")
        return look()
    if cmd == "reload":
        p.reload()
        log("reload")
        return look()
    if cmd == "closetab":
        if len(state["pages"]) > 1:
            p.close()
        log("closetab")
        return look()
    if cmd == "click-on":
        sel = " ".join(a)
        x, y = aim(p, sel)
        p.mouse.move(x, y, steps=8)
        p.mouse.click(x, y)
        log("click", x=x, y=y, label=sel)
        return snap()
    if cmd == "fill-in":
        sel, text = a[0], " ".join(a[1:])
        x, y = aim(p, sel)
        p.mouse.move(x, y, steps=8)
        p.mouse.click(x, y)
        p.keyboard.press("ControlOrMeta+a")  # then type over the selection, as a person does: the field never
        p.keyboard.type(text, delay=30)      # passes through empty, which would clear a Draft's median and range
        log("fill", x=x, y=y, label=sel, text=text)
        return snap()
    if cmd == "wait-for":
        sel = a[0]
        secs = float(a[1]) if len(a) > 1 else 15
        p.locator(sel).first.wait_for(state="visible", timeout=secs * 1000)
        log("wait", secs=0, label=sel)
        return snap()
    if cmd == "read":
        sel, attr = a[0], (a[1] if len(a) > 1 else "text")
        loc = p.locator(sel)
        vals = [loc.nth(i).inner_text() if attr == "text" else loc.nth(i).input_value() if attr == "value" else loc.nth(i).get_attribute(attr) for i in range(loc.count())]
        return "\n".join("" if v is None else v.replace("\n", " ") for v in vals) if vals else "(no match)"
    if cmd == "count":
        return str(p.locator(a[0]).count())
    if cmd == "box":
        b = p.locator(a[0]).first.bounding_box()
        return "(no box)" if b is None else " ".join(str(round(b[k])) for k in ("x", "y", "width", "height"))
    if cmd == "url":
        return p.url
    if cmd == "download":
        sel = " ".join(a)
        x, y = aim(p, sel)
        p.mouse.move(x, y, steps=8)
        with p.expect_download(timeout=30000) as dl:
            p.mouse.click(x, y)
        name = Path(dl.value.suggested_filename)
        (out / "downloads").mkdir(exist_ok=True)
        path, n = out / "downloads" / name, 1
        while path.exists():
            n += 1
            path = out / "downloads" / f"{name.stem}-{n}{name.suffix}"
        dl.value.save_as(str(path))
        log("download", label=sel, file=str(path), bytes=path.stat().st_size)
        return f"saved {path} ({path.stat().st_size} bytes) · {snap()}"
    if cmd == "card-text":
        lines = p.evaluate("() => { const c = window.__vugCards; return c && c.length ? c[c.length - 1].text : null; }")
        return "(no card drawn)" if lines is None else "\n".join(lines)
    if cmd == "clipboard":
        return p.evaluate("() => navigator.clipboard.readText()")
    if cmd == "shot":
        name = re.sub(r"[^a-zA-Z0-9._-]", "_", a[0] if a else "shot")
        shot = out / "shots" / f"{name}.png"
        settle()
        p.evaluate(HIDE_JS, True)
        p.screenshot(path=str(shot))
        p.evaluate(HIDE_JS, False)
        log("look", url=p.url, shot=str(shot))
        return f"shot: {shot}"
    raise ValueError(f"unknown command {cmd}")


def aim(p, sel):
    """Centre of the first visible match of `sel`, scrolled into view. Refuses when another element covers it,
    so a click always lands where a person's would."""
    loc = p.locator(sel).first
    loc.wait_for(state="visible", timeout=15000)
    loc.scroll_into_view_if_needed(timeout=5000)
    box = loc.bounding_box()
    x, y = round(box["x"] + box["width"] / 2), round(box["y"] + box["height"] / 2)
    hit = loc.evaluate(
        "(el, [x, y]) => { const h = document.elementFromPoint(x, y);"
        " return !h || h === el || el.contains(h) ? '' : (h.tagName.toLowerCase() + (h.dataset.pr ? '[data-pr=' + h.dataset.pr + ']' : '') + (h.className && typeof h.className === 'string' ? '.' + h.className.split(' ').join('.') : '')); }",
        [x, y])
    if hit:
        raise ValueError(f"{sel} is covered at ({x},{y}) by {hit}")
    state["cur"] = [x, y]
    overlay()
    return x, y


def snap():
    """Screenshot without the caption overlay, logged as a look, so each action has its resulting state on disk."""
    p = active()
    settle()
    state["shot"] += 1
    shot = out / "shots" / f"{state['shot']:03d}.png"
    p.evaluate(HIDE_JS, True)
    p.screenshot(path=str(shot))
    p.evaluate(HIDE_JS, False)
    log("look", url=p.url, shot=str(shot))
    return f"ok · {p.url} · shot {shot}"


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        cmd, a = body["cmd"], body.get("args", [])
        if cmd == "shutdown":
            self.send_response(200)
            self.end_headers()
            self.wfile.write(b"bye")
            log("shutdown")
            vids = [str(pg.video.path()) for pg in state["all_pages"] if pg.video]
            context.close()
            browser.close()
            (out / "videos.json").write_text(json.dumps(vids))
            sys.exit(0)
        try:
            text = do(cmd, a)
            code = 200
        except Exception as e:
            text = f"error: {e}"
            code = 400
            log("error", cmd=cmd, error=str(e))
        self.send_response(code)
        self.send_header("Content-Type", "text/plain; charset=utf-8")
        self.end_headers()
        self.wfile.write(text.encode())


if args.start_url != "about:blank":
    page.goto(args.start_url)
overlay()
log("start", label=args.label)
server = HTTPServer(("127.0.0.1", args.port), Handler)
server.timeout = 0.05
print(f"hbserver ready on {args.port}", flush=True)
while True:
    server.handle_request()
    try:  # pump Playwright's event loop between commands, so routed requests and page events never stall
        active().wait_for_timeout(1)
    except Exception:
        pass
