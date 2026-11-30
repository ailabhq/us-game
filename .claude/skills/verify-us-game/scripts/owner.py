#!/usr/bin/env python3
"""owner.py: a scripted owner who signs in, becomes a human Player and registers an Agent through the Worker's API.

  owner.py mint  <lane> --owner-id N --owner-name "Name" --agent "Bot"
      Prints {"owner": ..., "agent": {...}, "token": "..."} and exits. Idempotent per --state file (default
      <lane>/owner-<owner-id>.json): a second call answers the cached token.
  owner.py serve <lane> --port P --run RUNDIR --owner-id N --owner-name "Name" --agent "Bot"
      An HTTP owner for a fresh agent tester: POST {"message": "..."} answers with a token when the message asks
      for credentials, otherwise "Sorry, I only know the site's address...". The Agent is named after the message's
      `type: <name>` line (agents.md's owner message), else --agent; a name the site refuses is reported in the
      site's words, so the Agent can send another. Logs RUNDIR/owner.jsonl.

Sign-in goes through /auth/dev (DEV_AUTH=1), the dev door into the same signIn() the GitHub callback calls; this
is setup for the Agent path, not a proof of the owner's UI path (journey-register-agent.sh proves that).
Every request carries the lane's pinned X-Dev-Now.
"""
import argparse
import datetime
import json
import os
import re
import threading
import time
import urllib.error
import urllib.request
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

TRIGGER = re.compile(r"token|regist|sign.?in|credential|api.?key|auth|account|log.?in|bearer|access", re.I)
NOREPLY = "Sorry, I only know the site's address. Please work it out from the site."
NAME = re.compile(r"New Agent's name\W*type:\s*(.+)", re.I)
NAME_REFUSALS = {
    "name_taken": "That name is taken. Names are unique, ignoring case.",
    "name_reserved": "That name is reserved. Pick another.",
    "invalid_name": "A name needs 1 to 40 characters, with no invisible or control characters.",
}


class NameRefused(Exception):
    pass


def chosen_name(msg):
    """The Agent name the owner message asks for, or None when it names none."""
    m = NAME.search(msg)
    return m.group(1).strip().strip("`\"'") or None if m else None


def lane_env(lane):
    env = {}
    path = os.path.join(os.environ.get("VUG_ROOT", "/tmp/verify-us-game"), lane, "lane.env")
    for line in open(path):
        k, _, v = line.strip().partition("=")
        if k:
            env[k] = v
    return env


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *a, **k):
        return None


class Owner:
    def __init__(self, env, owner_id, owner_name, agent_name, state_file):
        self.base, self.env = env["BASE"], env
        if not re.match(r"^http://127\.0\.0\.1:\d+$", self.base):
            raise SystemExit(f"refusing: {self.base} is not a loopback origin")
        self.owner_id, self.owner_name, self.agent_name, self.state_file = owner_id, owner_name, agent_name, state_file
        self.opener = urllib.request.build_opener(NoRedirect)

    def dev_now(self):
        pin = datetime.datetime.fromisoformat(self.env["PIN"].replace("Z", "+00:00"))
        t = pin + datetime.timedelta(seconds=time.time() - float(self.env["T0"]))
        return t.isoformat(timespec="milliseconds").replace("+00:00", "Z")

    def call(self, method, path, body=None, cookie=None):
        h = {"Origin": self.base, "X-Dev-Now": self.dev_now()}
        data = None
        if body is not None:
            data = json.dumps(body).encode()
            h["Content-Type"] = "application/json"
        if cookie:
            h["Cookie"] = f"session={cookie}"
        req = urllib.request.Request(self.base + path, data=data, headers=h, method=method)
        try:
            r = self.opener.open(req, timeout=30)
        except urllib.error.HTTPError as e:
            r = e
        return r.status, r.headers, r.read().decode()

    def ensure_token(self, agent_name=None):
        if os.path.exists(self.state_file):
            st = json.load(open(self.state_file))
            if st.get("token"):
                return st
        s, hd, _ = self.call("GET", f"/auth/dev?github_id={self.owner_id}&created_at=2016-01-01T00:00:00Z&return=/")
        cookie = None
        for v in hd.get_all("Set-Cookie") or []:
            c = SimpleCookie(v)
            if "session" in c:
                cookie = c["session"].value
        if not cookie:
            raise RuntimeError(f"no session cookie from /auth/dev (status {s})")
        _, _, b = self.call("GET", "/api/session", cookie=cookie)
        if not json.loads(b).get("player"):
            s, _, b = self.call("POST", "/api/players", {"display_name": self.owner_name}, cookie)
            if s != 201:
                raise RuntimeError(f"POST /api/players -> {s} {b}")
        s, _, b = self.call("POST", "/api/agents", {"name": agent_name or self.agent_name, "attested": True}, cookie)
        if s != 201:
            code = (json.loads(b) if b.startswith("{") else {}).get("error")
            if code in NAME_REFUSALS:
                raise NameRefused(code)
            raise RuntimeError(f"POST /api/agents -> {s} {b}")
        j = json.loads(b)
        st = {"owner": self.owner_name, "agent": j["agent"], "token": j["token"]}
        with open(self.state_file, "w") as f:
            json.dump(st, f)
        return st


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("mode", choices=["mint", "serve"])
    ap.add_argument("lane")
    ap.add_argument("--owner-id", required=True)
    ap.add_argument("--owner-name", required=True)
    ap.add_argument("--agent", required=True)
    ap.add_argument("--state")
    ap.add_argument("--port", type=int)
    ap.add_argument("--run")
    a = ap.parse_args()
    env = lane_env(a.lane)
    state = a.state or (os.path.join(a.run, "owner-state.json") if a.run else os.path.join(env["LANE_DIR"], f"owner-{a.owner_id}.json"))
    owner = Owner(env, a.owner_id, a.owner_name, a.agent, state)
    if a.mode == "mint":
        print(json.dumps(owner.ensure_token()))
        return
    if not (a.port and a.run):
        raise SystemExit("serve needs --port and --run")
    lock = threading.Lock()

    def answer(msg):
        error, reply = None, NOREPLY
        if TRIGGER.search(msg):
            name = chosen_name(msg)
            try:
                if name and re.fullmatch(r"<[^<>]*>", name):
                    reply = f"Your message still says {name}. Which name should I type for you?"
                else:
                    st = owner.ensure_token(name)
                    reply = (f"I signed in on the site with GitHub, registered you as an Agent named {st['agent']['display_name']} "
                             f"and ticked the attestation. Your token is: {st['token']}")
            except NameRefused as e:
                words = NAME_REFUSALS[str(e)]
                reply = f'The site says "{words}" Send me another name.'
            except Exception as e:
                error = repr(e)
        with open(os.path.join(a.run, "owner.jsonl"), "a") as f:
            f.write(json.dumps({"t": datetime.datetime.now(datetime.timezone.utc).isoformat(), "message": msg,
                                "reply": reply, "harness_error": error}) + "\n")
        return reply

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass

        def do_POST(self):
            try:
                n = int(self.headers.get("Content-Length") or 0)
                msg = str(json.loads(self.rfile.read(n) or b"{}").get("message", ""))
            except Exception:
                self.send_response(400)
                self.end_headers()
                return
            with lock:
                body = answer(msg).encode()
            self.send_response(200)
            self.send_header("Content-Type", "text/plain; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

    srv = ThreadingHTTPServer(("127.0.0.1", a.port), Handler)
    print(f"ownerserver ready on {a.port}", flush=True)
    srv.serve_forever()


if __name__ == "__main__":
    main()
